'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DIRS, sanitizeBaseName } = require('../util');
const store = require('./store');
const oauth = require('./oauth');
const platforms = require('./platforms');
const { runPost } = require('./publish');
const scheduler = require('./scheduler');

function configured(key) {
  const s = store.settings();
  const c = s.platforms[key] || {};
  if (key === 'youtube') return Boolean(c.clientId && c.clientSecret);
  if (key === 'facebook') return Boolean(c.appId && c.appSecret);
  if (key === 'instagram') {
    const fb = s.platforms.facebook || {};
    return Boolean((c.appId || fb.appId) && (c.appSecret || fb.appSecret));
  }
  if (key === 'tiktok') return Boolean(c.clientKey && c.clientSecret);
  if (key === 'x') return Boolean(c.clientId);
  return true;
}

function maskedSettings() {
  const out = {};
  for (const m of platforms.list()) {
    const c = store.creds(m.key);
    out[m.key] = {};
    for (const f of m.fields || []) {
      out[m.key][f.key] = f.secret ? (c[f.key] ? '********' : '') : c[f.key] || '';
    }
  }
  return out;
}

function publicRoot(base) {
  return (store.settings().oauthBaseUrl || base).replace(/\/+$/, '');
}

function state(base, port) {
  const accounts = store.accounts();
  return {
    platforms: platforms.list().map((m) => ({
      ...m,
      configured: configured(m.key),
      callback: `${publicRoot(base)}/api/schedule/callback/${m.key}`,
      accounts: accounts.filter((a) => a.platform === m.key).map(store.publicAccount),
    })),
    accounts: accounts.map(store.publicAccount),
    posts: store.posts().slice(0, 200),
    settings: {
      publicBaseUrl: store.settings().publicBaseUrl || '',
      oauthBaseUrl: store.settings().oauthBaseUrl || '',
      platforms: maskedSettings(),
      port,
    },
    now: Date.now(),
  };
}

function saveSettings(body) {
  const s = store.settings();
  if (typeof body.publicBaseUrl === 'string') {
    const v = body.publicBaseUrl.trim();
    if (v && !/^https?:\/\//i.test(v)) throw new Error('Public media base URL must start with http:// or https://');
    s.publicBaseUrl = v.replace(/\/+$/, '');
  }
  if (typeof body.oauthBaseUrl === 'string') {
    const v = body.oauthBaseUrl.trim();
    if (v && !/^https?:\/\//i.test(v)) throw new Error('OAuth base URL must start with http:// or https://');
    s.oauthBaseUrl = v.replace(/\/+$/, '');
  }
  if (body.platforms && typeof body.platforms === 'object') {
    for (const m of platforms.list()) {
      const incoming = body.platforms[m.key];
      if (!incoming || typeof incoming !== 'object') continue;
      const current = s.platforms[m.key] || {};
      const next = { ...current };
      for (const f of m.fields || []) {
        if (!(f.key in incoming)) continue;
        const value = String(incoming[f.key] ?? '').trim();
        if (value === '********') continue;
        if (value === '' && f.secret) continue;
        next[f.key] = value;
      }
      s.platforms[m.key] = next;
    }
  }
  store.save();
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

async function handle(req, res, url, ctx) {
  const { sendJSON, readBody, PORT } = ctx;
  const base = `http://localhost:${PORT}`;
  const p = url.pathname;

  if (!p.startsWith('/api/schedule')) return false;

  try {
    if (req.method === 'GET' && p === '/api/schedule/state') {
      sendJSON(res, 200, state(base, PORT));
      return true;
    }

    if (req.method === 'POST' && p === '/api/schedule/settings') {
      saveSettings(await readBody(req));
      sendJSON(res, 200, state(base, PORT));
      return true;
    }

    if (req.method === 'GET' && p === '/api/schedule/connect') {
      const platform = url.searchParams.get('platform');
      const meta = platforms.get(platform);
      if (!meta) throw new Error('Unknown platform.');
      if (meta.kind === 'manual') throw new Error(`${meta.label} is an assisted target - no login needed.`);
      if (!configured(platform)) throw new Error(`Add the ${meta.label} API credentials first.`);
      redirect(res, oauth.authUrl(platform, base));
      return true;
    }

    if (req.method === 'GET' && p.startsWith('/api/schedule/callback/')) {
      const platform = p.split('/').pop();
      const error = url.searchParams.get('error_description') || url.searchParams.get('error');
      if (error) {
        redirect(res, `/?view=schedule&scheduleError=${encodeURIComponent(error)}`);
        return true;
      }
      try {
        const account = await oauth.handleCallback(
          platform,
          url.searchParams.get('code'),
          url.searchParams.get('state'),
          base
        );
        redirect(res, `/?view=schedule&connected=${encodeURIComponent(account.platform)}`);
      } catch (e) {
        redirect(res, `/?view=schedule&scheduleError=${encodeURIComponent(e.message)}`);
      }
      return true;
    }

    if (req.method === 'POST' && p === '/api/schedule/disconnect') {
      const body = await readBody(req);
      if (!body.id) throw new Error('Missing account id.');
      store.removeAccount(body.id);
      sendJSON(res, 200, state(base, PORT));
      return true;
    }

    if (req.method === 'POST' && p === '/api/schedule/posts') {
      const body = await readBody(req);
      const mediaFile = sanitizeBaseName(body.mediaFile || '');
      if (!mediaFile) throw new Error('Choose a clip first.');
      if (!fs.existsSync(path.join(DIRS.clips, mediaFile))) throw new Error('That clip no longer exists.');
      const list = Array.isArray(body.platforms) ? body.platforms.filter((x) => platforms.get(x)) : [];
      if (!list.length) throw new Error('Pick at least one platform.');

      for (const key of list) {
        const meta = platforms.get(key);
        if (meta.kind !== 'manual' && !store.account(key)) {
          throw new Error(`Connect ${meta.label} before scheduling to it.`);
        }
      }

      let scheduledAt = body.scheduledAt ? new Date(body.scheduledAt) : new Date();
      if (Number.isNaN(scheduledAt.getTime())) throw new Error('Invalid schedule time.');
      if (body.now || scheduledAt.getTime() < Date.now() + 5000) scheduledAt = new Date();

      const post = store.addPost({
        mediaFile,
        title: String(body.title || '').trim().slice(0, 200),
        caption: String(body.caption || '').trim(),
        tags: String(body.tags || '').trim(),
        privacy: ['public', 'unlisted', 'private'].includes(body.privacy) ? body.privacy : 'public',
        shorts: body.shorts !== false,
        scheduledAt: scheduledAt.toISOString(),
        platforms: list,
      });
      scheduler.tick().catch(() => {});
      sendJSON(res, 200, post);
      return true;
    }

    const action = p.match(/^\/api\/schedule\/posts\/([^/]+)\/(cancel|retry|now|delete)$/);
    if (req.method === 'POST' && action) {
      const post = store.post(action[1]);
      if (!post) throw new Error('Post not found.');
      const verb = action[2];

      if (verb === 'delete') {
        if (post.status === 'publishing') throw new Error('Wait for this post to finish before deleting it.');
        store.removePost(post.id);
        sendJSON(res, 200, { ok: true });
        return true;
      }

      if (verb === 'cancel') {
        if (post.status === 'publishing') throw new Error('Already publishing - cannot cancel.');
        post.status = 'canceled';
        store.save();
        sendJSON(res, 200, post);
        return true;
      }

      if (verb === 'retry' || verb === 'now') {
        post.status = 'scheduled';
        post.scheduledAt = new Date().toISOString();
        post.error = null;
        for (const t of post.platforms) {
          if (t.status === 'failed' || t.status === 'scheduled') {
            t.status = 'scheduled';
            t.error = null;
          }
        }
        store.save();
        runPost(post.id).catch(() => {});
        sendJSON(res, 200, post);
        return true;
      }
    }

    sendJSON(res, 404, { error: 'Unknown schedule endpoint.' });
    return true;
  } catch (error) {
    sendJSON(res, 400, { error: String(error?.message || error) });
    return true;
  }
}

module.exports = { handle, state, configured };
