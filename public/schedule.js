'use strict';

/* ClipForge - Schedule tab (single-user scheduler) */
(() => {

const S = { data: null, clips: [], pending: null, busy: false };

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (v) =>
  String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function toastSafe(message, detail, kind = 'ok') {
  if (typeof window.toast === 'function') window.toast(message, detail, kind);
  else console.log(`[${kind}] ${message}${detail ? ` - ${detail}` : ''}`);
}

function fmtWhen(iso) {
  if (!iso) return 'now';
  const d = new Date(iso);
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function localInputValue(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultWhen() {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
  return localInputValue(d);
}

function statusChip(status) {
  const map = {
    scheduled: ['scheduled', 'Scheduled'],
    publishing: ['publishing', 'Publishing'],
    published: ['ok', 'Published'],
    partial: ['warn', 'Partial'],
    failed: ['err', 'Failed'],
    canceled: ['muted', 'Canceled'],
    manual: ['info', 'Manual'],
  };
  const [cls, label] = map[status] || ['muted', status || 'Unknown'];
  return `<span class="sched-chip ${cls}">${esc(label)}</span>`;
}

function platformName(key) {
  const p = S.data?.platforms?.find((x) => x.key === key);
  return p?.label || key;
}

function platformMeta(key) {
  return S.data?.platforms?.find((x) => x.key === key) || null;
}

/* ---------------- accounts ---------------- */

function renderAccounts() {
  const wrap = $('#schedAccounts');
  if (!wrap || !S.data) return;
  const total = S.data.accounts.length;
  $('#schedAccPill').textContent = `${total} connected`;

  wrap.innerHTML = S.data.platforms
    .map((p) => {
      const accounts = p.accounts || [];
      const connected = accounts.length > 0;
      const isManual = p.kind === 'manual';
      const badge = isManual
        ? '<span class="sched-chip info">Assisted</span>'
        : connected
          ? '<span class="sched-chip ok">Connected</span>'
          : p.configured
            ? '<span class="sched-chip warn">Not connected</span>'
            : '<span class="sched-chip muted">Needs API keys</span>';

      const accountRows = accounts
        .map(
          (a) => `<div class="sched-account">
            ${a.avatar ? `<img src="${esc(a.avatar)}" alt="">` : `<div class="sched-avatar">${esc((a.name || p.label).slice(0, 1).toUpperCase())}</div>`}
            <div class="sched-account-main"><b>${esc(a.name || p.label)}</b><span>${esc(a.externalId || '')}</span></div>
            <button class="btn ghost sm" data-disconnect="${esc(a.id)}">Disconnect</button>
          </div>`
        )
        .join('');

      let action = '';
      if (isManual) {
        action = `<a class="btn ghost sm" href="${esc(p.uploadUrl)}" target="_blank" rel="noopener">Open upload</a>`;
      } else if (connected) {
        action = `<button class="btn ghost sm" data-connect="${esc(p.key)}">Reconnect</button>`;
      } else if (p.configured) {
        action = `<button class="btn primary sm" data-connect="${esc(p.key)}">Connect ${esc(p.label)}</button>`;
      } else {
        action = `<button class="btn ghost sm" data-open-settings="1">Add API keys</button>`;
      }

      return `<div class="sched-platform" style="--accent:${esc(p.color || '#666')}">
        <div class="sched-platform-head">
          <div><b>${esc(p.label)}</b> ${badge}</div>
          ${action}
        </div>
        <p class="panel-sub">${esc(p.blurb || '')}</p>
        ${accountRows}
      </div>`;
    })
    .join('');

  $$('[data-connect]', wrap).forEach((b) => b.addEventListener('click', () => {
    window.location.href = `/api/schedule/connect?platform=${encodeURIComponent(b.dataset.connect)}`;
  }));
  $$('[data-disconnect]', wrap).forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Disconnect this account?')) return;
    try {
      S.data = await api('/api/schedule/disconnect', { method: 'POST', body: { id: b.dataset.disconnect } });
      renderAll();
    } catch (e) {
      toastSafe('Could not disconnect', e.message, 'err');
    }
  }));
  $$('[data-open-settings]', wrap).forEach((b) => b.addEventListener('click', () => {
    $('#schedSettings').open = true;
    $('#schedSettings').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));
}

/* ---------------- settings ---------------- */

function renderSettings() {
  const wrap = $('#schedSettingsBody');
  if (!wrap || !S.data) return;
  const st = S.data.settings;

  const rows = S.data.platforms
    .filter((p) => p.kind === 'oauth')
    .map((p) => {
      const values = st.platforms[p.key] || {};
      const fields = (p.fields || [])
        .map(
          (f) => `<label class="field"><span>${esc(f.label)}</span>
            <input data-cfg-platform="${esc(p.key)}" data-cfg-field="${esc(f.key)}" value="${esc(values[f.key] || '')}" ${f.secret ? 'type="password" autocomplete="new-password"' : ''} placeholder="${esc(f.secret && values[f.key] ? 'saved - leave blank to keep' : '')}">
          </label>`
        )
        .join('');
      return `<div class="sched-cfg">
        <div class="sched-cfg-head"><b>${esc(p.label)}</b><a href="${esc(p.consoleUrl || '#')}" target="_blank" rel="noopener">developer console</a></div>
        <div class="grid-2">${fields}</div>
        <p class="panel-sub">Redirect URI: <code>${esc(p.callback)}</code></p>
      </div>`;
    })
    .join('');

  wrap.innerHTML = `<label class="field"><span>Public OAuth base URL (HTTPS tunnel - required by TikTok; optional for X)</span>
      <input id="schedOauthBase" value="${esc(st.oauthBaseUrl || '')}" placeholder="https://your-tunnel.example.com">
      <span class="panel-sub">Used only to build redirect URIs. Leave blank for localhost (YouTube, Facebook, Instagram).</span>
    </label>
    <label class="field"><span>Public media base URL (Instagram / Threads)</span>
      <input id="schedPublicBase" value="${esc(st.publicBaseUrl || '')}" placeholder="https://your-site.com/clips">
      <span class="panel-sub">Instagram only accepts a public video URL. Point this at a web folder that serves the same files as your clips folder.</span>
    </label>${rows}`;
}

async function saveSettings() {
  const platforms = {};
  $$('[data-cfg-platform]').forEach((input) => {
    const p = input.dataset.cfgPlatform;
    platforms[p] = platforms[p] || {};
    platforms[p][input.dataset.cfgField] = input.value;
  });
  try {
    S.data = await api('/api/schedule/settings', {
      method: 'POST',
      body: { publicBaseUrl: $('#schedPublicBase')?.value || '', oauthBaseUrl: $('#schedOauthBase')?.value || '', platforms },
    });
    renderAll();
    toastSafe('Credentials saved', 'Connect each platform when ready.');
  } catch (e) {
    toastSafe('Could not save credentials', e.message, 'err');
  }
}

/* ---------------- composer ---------------- */

function renderClips() {
  const sel = $('#schedClip');
  if (!sel) return;
  const prev = sel.value || S.pending;
  const list = S.clips || [];
  sel.innerHTML = list.length
    ? list.map((c) => `<option value="${esc(c.file)}">${esc(c.name)} - ${esc(c.format.toUpperCase())} - ${(c.size / 1048576).toFixed(1)} MB</option>`).join('')
    : '<option value="">No clips yet - cut one first</option>';
  if (prev && list.some((c) => c.file === prev)) sel.value = prev;
  S.pending = null;
}

function renderComposerPlatforms() {
  const wrap = $('#schedPlatforms');
  if (!wrap || !S.data) return;
  wrap.innerHTML = S.data.platforms
    .map((p) => {
      const connected = (p.accounts || []).length > 0;
      const disabled = p.kind === 'oauth' && !connected;
      const checked = p.kind === 'oauth' && connected;
      return `<label class="sched-check ${disabled ? 'disabled' : ''}" title="${esc(disabled ? 'Connect this account first' : p.blurb || '')}">
        <input type="checkbox" data-platform="${esc(p.key)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
        <span class="dot" style="background:${esc(p.color || '#888')}"></span>
        <span>${esc(p.label)}</span>
        ${p.kind === 'manual' ? '<em>manual</em>' : ''}
      </label>`;
    })
    .join('');
  updateHint();
}

function updateHint() {
  const checked = $$('[data-platform]:checked').map((i) => i.dataset.platform);
  const hint = $('#schedHint');
  if (!hint) return;
  const bits = [];
  if (checked.includes('instagram') && !S.data?.settings?.publicBaseUrl) {
    bits.push('Instagram needs a public media URL in API settings.');
  }
  if (checked.includes('rumble') || checked.includes('twitch')) {
    bits.push('Rumble/Twitch are manual hand-offs - open the link after posting.');
  }
  if (!bits.length) bits.push('Times use this PC clock. Past times post immediately.');
  hint.textContent = bits.join(' ');
}

function selectedPlatforms() {
  return $$('[data-platform]:checked').map((i) => i.dataset.platform);
}

async function submitPost(now) {
  if (S.busy) return;
  const mediaFile = $('#schedClip').value;
  const platforms = selectedPlatforms();
  if (!mediaFile) return toastSafe('Pick a clip first', '', 'err');
  if (!platforms.length) return toastSafe('Pick at least one platform', '', 'err');

  const whenValue = $('#schedWhen').value;
  const scheduledAt = now || !whenValue ? new Date().toISOString() : new Date(whenValue).toISOString();

  S.busy = true;
  $('#schedSubmit').disabled = true;
  try {
    await api('/api/schedule/posts', {
      method: 'POST',
      body: {
        mediaFile,
        title: $('#schedTitle').value,
        caption: $('#schedCaption').value,
        tags: $('#schedTags').value,
        platforms,
        scheduledAt,
        privacy: $('#schedPrivacy').value,
        shorts: $('#schedShorts').checked,
        now: Boolean(now),
      },
    });
    toastSafe(now ? 'Posting now' : 'Post scheduled', platforms.map(platformName).join(', '));
    await loadSchedule();
  } catch (e) {
    toastSafe('Could not schedule', e.message, 'err');
  } finally {
    S.busy = false;
    $('#schedSubmit').disabled = false;
  }
}

/* ---------------- queue ---------------- */

function renderPosts() {
  const wrap = $('#schedPosts');
  if (!wrap || !S.data) return;
  const posts = S.data.posts || [];
  const active = posts.filter((p) => p.status === 'scheduled' || p.status === 'publishing').length;
  $('#schedQueuePill').textContent = `${active} active / ${posts.length} total`;
  const badge = $('#schedBadge');
  if (badge) {
    badge.textContent = String(active);
    badge.classList.toggle('hidden', active === 0);
  }

  if (!posts.length) {
    wrap.innerHTML = '<div class="sched-empty">Nothing scheduled yet. Pick a clip above and queue it.</div>';
    return;
  }

  wrap.innerHTML = posts
    .map((p) => {
      const targets = (p.platforms || [])
        .map((t) => {
          const meta = platformMeta(t.platform);
          const link = t.url
            ? `<a href="${esc(t.url)}" target="_blank" rel="noopener">open</a>`
            : '';
          const detail = t.error || t.note || '';
          return `<div class="sched-target ${esc(t.status)}">
            <span class="sched-target-name">${esc(meta?.label || t.platform)}</span>
            ${statusChip(t.status)}
            ${link}
            ${detail ? `<span class="sched-target-note" title="${esc(detail)}">${esc(detail)}</span>` : ''}
          </div>`;
        })
        .join('');

      const actions = [];
      if (p.status === 'scheduled') actions.push(`<button class="btn ghost sm" data-action="cancel" data-id="${esc(p.id)}">Cancel</button>`);
      if (p.status === 'failed' || p.status === 'partial') actions.push(`<button class="btn primary sm" data-action="retry" data-id="${esc(p.id)}">Retry</button>`);
      if (p.status === 'scheduled') actions.push(`<button class="btn ghost sm" data-action="now" data-id="${esc(p.id)}">Post now</button>`);
      if (p.status !== 'publishing') actions.push(`<button class="btn ghost sm" data-action="delete" data-id="${esc(p.id)}">Delete</button>`);
      const manual = (p.platforms || []).some((t) => t.status === 'manual');
      if (manual) actions.push(`<button class="btn ghost sm" data-action="copy" data-id="${esc(p.id)}">Copy caption</button>`);

      return `<article class="sched-post">
        <div class="sched-post-main">
          <div class="sched-post-title">
            <b>${esc(p.title || p.mediaFile)}</b>
            ${statusChip(p.status)}
          </div>
          <div class="sched-post-sub">${esc(p.mediaFile)} &middot; ${p.status === 'published' ? 'posted' : 'scheduled'} ${esc(fmtWhen(p.scheduledAt))}${p.privacy ? ` &middot; ${esc(p.privacy)}` : ''}</div>
          <div class="sched-targets">${targets}</div>
        </div>
        <div class="sched-post-actions">${actions.join('')}</div>
      </article>`;
    })
    .join('');

  $$('[data-action]', wrap).forEach((b) => b.addEventListener('click', () => postAction(b.dataset.action, b.dataset.id)));
}

async function postAction(action, id) {
  const post = (S.data?.posts || []).find((p) => p.id === id);
  if (!post) return;

  if (action === 'copy') {
    const text = [post.caption, post.tags ? String(post.tags).split(/[,\s]+/).filter(Boolean).map((t) => `#${t.replace(/^#/, '')}`).join(' ') : '']
      .filter(Boolean)
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      toastSafe('Caption copied', 'Paste it into the platform.');
    } catch {
      toastSafe('Could not copy', 'Select the caption manually.', 'err');
    }
    return;
  }

  if (action === 'delete' && !confirm('Delete this post from the queue?')) return;

  try {
    if (action === 'delete') await api(`/api/schedule/posts/${encodeURIComponent(id)}/delete`, { method: 'POST' });
    else await api(`/api/schedule/posts/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
    await loadSchedule();
  } catch (e) {
    toastSafe('Action failed', e.message, 'err');
  }
}

/* ---------------- orchestration ---------------- */

function renderAll() {
  renderAccounts();
  renderSettings();
  renderClips();
  renderComposerPlatforms();
  renderPosts();
}

async function loadSchedule() {
  try {
    const [data, clips] = await Promise.all([api('/api/schedule/state'), api('/api/clips')]);
    S.data = data;
    S.clips = clips.clips || [];
    renderAll();
  } catch (e) {
    const banner = $('#schedBanner');
    if (banner) {
      banner.textContent = `Could not load scheduler: ${e.message}`;
      banner.classList.remove('hidden');
    }
  }
}

function bannerFromQuery() {
  const params = new URLSearchParams(window.location.search);
  const banner = $('#schedBanner');
  const connected = params.get('connected');
  const error = params.get('scheduleError');
  if (banner && (connected || error)) {
    banner.textContent = connected ? `${platformName(connected)} connected.` : `Connection failed: ${error}`;
    banner.classList.toggle('banner-ok', Boolean(connected));
    banner.classList.remove('hidden');
  }
  if (connected || error) {
    params.delete('connected');
    params.delete('scheduleError');
    const qs = params.toString();
    history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}#schedule`);
  }
  return params;
}

window.loadSchedule = loadSchedule;
window.scheduleClip = (file) => {
  S.pending = file;
  const nav = document.querySelector('[data-view="schedule"]');
  if (nav) nav.click();
  setTimeout(() => {
    const sel = $('#schedClip');
    if (sel && file) sel.value = file;
  }, 300);
};

document.addEventListener('DOMContentLoaded', () => {
  const params = bannerFromQuery();
  if (params.get('scheduleMedia')) S.pending = params.get('scheduleMedia');

  $('#schedRefresh')?.addEventListener('click', loadSchedule);
  $('#schedSettingsToggle')?.addEventListener('click', () => {
    const d = $('#schedSettings');
    if (d) {
      d.open = !d.open;
      d.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });
  $('#schedSettingsSave')?.addEventListener('click', saveSettings);
  $('#schedForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    submitPost(false);
  });
  $('#schedNowBtn')?.addEventListener('click', () => submitPost(true));
  $('#schedPlatforms')?.addEventListener('change', updateHint);
  $('#schedWhen').value = defaultWhen();

  if (params.get('view') === 'schedule') {
    const nav = document.querySelector('[data-view="schedule"]');
    if (nav) nav.click();
  }
  loadSchedule();
});
})();
