'use strict';

const crypto = require('node:crypto');
const store = require('./store');

const SCOPES = {
  youtube:
    'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
  facebook: 'pages_show_list,pages_read_engagement,pages_manage_posts,business_management',
  instagram:
    'pages_show_list,pages_read_engagement,pages_manage_posts,business_management,instagram_basic,instagram_content_publish',
  tiktok: 'user.info.basic,video.publish,video.upload',
  x: 'tweet.read tweet.write users.read media.write offline.access',
};

function secret() {
  return store.settings().stateSecret;
}

function callbackUrl(platform, base) {
  const root = (store.settings().oauthBaseUrl || base).replace(/\/+$/, '');
  return `${root}/api/schedule/callback/${platform}`;
}

function signState(platform) {
  const payload = Buffer.from(
    JSON.stringify({ p: platform, t: Date.now(), n: crypto.randomBytes(6).toString('hex') })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyState(state, platform) {
  if (!state || typeof state !== 'string' || !state.includes('.')) return false;
  const [payload, sig] = state.split('.');
  const expected = crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
  const a = Buffer.from(sig || '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.p !== platform) return false;
    return Date.now() - Number(data.t || 0) < 20 * 60 * 1000;
  } catch {
    return false;
  }
}

function fbCreds() {
  const s = store.settings();
  const fb = s.platforms.facebook || {};
  const ig = s.platforms.instagram || {};
  return {
    appId: ig.appId || fb.appId || '',
    appSecret: ig.appSecret || fb.appSecret || '',
  };
}

function authUrl(platform, base) {
  const s = store.settings();
  const redirect = callbackUrl(platform, base);
  const state = signState(platform);

  if (platform === 'youtube') {
    const c = s.platforms.youtube || {};
    const params = new URLSearchParams({
      client_id: c.clientId || '',
      redirect_uri: redirect,
      response_type: 'code',
      scope: SCOPES.youtube,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
  }

  if (platform === 'facebook' || platform === 'instagram') {
    const { appId } = fbCreds();
    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirect,
      response_type: 'code',
      state,
      scope: SCOPES[platform],
    });
    return `https://www.facebook.com/v21.0/dialog/oauth?${params}`;
  }

  if (platform === 'tiktok') {
    const c = s.platforms.tiktok || {};
    const params = new URLSearchParams({
      client_key: c.clientKey || '',
      scope: SCOPES.tiktok,
      response_type: 'code',
      redirect_uri: redirect,
      state,
    });
    return `https://www.tiktok.com/v2/auth/authorize/?${params}`;
  }

  if (platform === 'x') {
    const c = s.platforms.x || {};
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    s.pending[state] = { verifier, createdAt: Date.now() };
    store.save();
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: c.clientId || '',
      redirect_uri: redirect,
      scope: SCOPES.x,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    return `https://twitter.com/i/oauth2/authorize?${params}`;
  }

  throw new Error(`Unsupported platform: ${platform}`);
}

async function exchangeGoogle(code, base) {
  const c = store.settings().platforms.youtube || {};
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: c.clientId || '',
      client_secret: c.clientSecret || '',
      redirect_uri: callbackUrl('youtube', base),
      grant_type: 'authorization_code',
    }),
  });
  const token = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(token.error_description || token.error || 'Google token exchange failed');

  const channelRes = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
    headers: { authorization: `Bearer ${token.access_token}` },
  });
  const channel = await channelRes.json().catch(() => ({}));
  const info = channel?.items?.[0];
  if (!info) throw new Error('No YouTube channel found for this Google account.');

  return store.upsertAccount({
    platform: 'youtube',
    externalId: info.id,
    name: info.snippet?.title || 'YouTube channel',
    avatar: info.snippet?.thumbnails?.default?.url || null,
    accessToken: token.access_token,
    refreshToken: token.refresh_token || null,
    tokenExpiresAt: Date.now() + (token.expires_in || 3600) * 1000,
    meta: { channelId: info.id },
  });
}

async function exchangeMeta(code, base, platform) {
  const { appId, appSecret } = fbCreds();
  const shortRes = await fetch(
    `https://graph.facebook.com/v21.0/oauth/access_token?${new URLSearchParams({
      client_id: appId,
      client_secret: appSecret,
      redirect_uri: callbackUrl(platform, base),
      code,
    })}`
  );
  const short = await shortRes.json().catch(() => ({}));
  if (!shortRes.ok || !short.access_token) {
    throw new Error(short.error?.message || 'Facebook token exchange failed');
  }

  const longRes = await fetch(
    `https://graph.facebook.com/v21.0/oauth/access_token?${new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: short.access_token,
    })}`
  );
  const long = await longRes.json().catch(() => ({}));
  const longLived = long.access_token || short.access_token;

  const fields =
    platform === 'instagram'
      ? 'id,name,access_token,picture,instagram_business_account{id,username,profile_picture_url}'
      : 'id,name,access_token,picture';
  const pagesRes = await fetch(
    `https://graph.facebook.com/v21.0/me/accounts?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(longLived)}`
  );
  const pages = await pagesRes.json().catch(() => ({}));
  if (!pagesRes.ok) throw new Error(pages.error?.message || 'Could not list Facebook Pages');

  const list = pages.data || [];
  if (!list.length) {
    throw new Error('No Facebook Page found. Create a Page first - personal profiles cannot be posted to via the API.');
  }

  if (platform === 'instagram') {
    const page = list.find((p) => p.instagram_business_account);
    if (!page) {
      throw new Error(
        'No Instagram Business/Creator account is linked to your Facebook Pages. Link one in Meta Business Suite first.'
      );
    }
    const ig = page.instagram_business_account;
    return store.upsertAccount({
      platform: 'instagram',
      externalId: ig.id,
      name: ig.username ? `@${ig.username}` : 'Instagram account',
      avatar: ig.profile_picture_url || page.picture?.data?.url || null,
      accessToken: page.access_token,
      tokenExpiresAt: null,
      meta: {
        igUserId: ig.id,
        username: ig.username || null,
        pageId: page.id,
        pageName: page.name,
        pageToken: page.access_token,
        userToken: longLived,
        pages: list.map((p) => ({ id: p.id, name: p.name })),
      },
    });
  }

  const page = list[0];
  return store.upsertAccount({
    platform: 'facebook',
    externalId: page.id,
    name: page.name || 'Facebook Page',
    avatar: page.picture?.data?.url || null,
    accessToken: page.access_token,
    tokenExpiresAt: null,
    meta: {
      pageId: page.id,
      pageName: page.name,
      userToken: longLived,
      pages: list.map((p) => ({ id: p.id, name: p.name })),
    },
  });
}

async function exchangeTikTok(code, base) {
  const c = store.settings().platforms.tiktok || {};
  const res = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: c.clientKey || '',
      client_secret: c.clientSecret || '',
      code,
      grant_type: 'authorization_code',
      redirect_uri: callbackUrl('tiktok', base),
    }),
  });
  const token = await res.json().catch(() => ({}));
  if (!res.ok || !token.access_token) {
    throw new Error(token.error_description || token.error || 'TikTok token exchange failed');
  }

  let profile = { display_name: 'TikTok account', avatar_url: null };
  try {
    const infoRes = await fetch('https://open.tiktokapis.com/v2/user/info/?fields=display_name,avatar_url', {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    const info = await infoRes.json().catch(() => ({}));
    if (info?.data?.user) profile = { ...profile, ...info.data.user };
  } catch {
    /* profile is optional */
  }

  return store.upsertAccount({
    platform: 'tiktok',
    externalId: token.open_id,
    name: profile.display_name || 'TikTok account',
    avatar: profile.avatar_url || null,
    accessToken: token.access_token,
    refreshToken: token.refresh_token || null,
    tokenExpiresAt: Date.now() + (token.expires_in || 86400) * 1000,
    meta: { openId: token.open_id },
  });
}

async function exchangeX(code, state, base) {
  const c = store.settings().platforms.x || {};
  const pending = store.settings().pending[state];
  if (!pending?.verifier) throw new Error('X login expired. Start again.');

  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  if (c.clientSecret) {
    headers.authorization = `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`;
  }
  const res = await fetch('https://api.x.com/2/oauth2/token', {
    method: 'POST',
    headers,
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: callbackUrl('x', base),
      client_id: c.clientId || '',
      code_verifier: pending.verifier,
    }),
  });
  const token = await res.json().catch(() => ({}));
  if (!res.ok || !token.access_token) {
    throw new Error(token.error_description || token.error || 'X token exchange failed');
  }
  delete store.settings().pending[state];
  store.save();

  const meRes = await fetch('https://api.x.com/2/users/me?user.fields=profile_image_url,username,name', {
    headers: { authorization: `Bearer ${token.access_token}` },
  });
  const me = await meRes.json().catch(() => ({}));
  const user = me?.data;
  if (!user?.id) throw new Error('Could not read the X profile.');

  return store.upsertAccount({
    platform: 'x',
    externalId: user.id,
    name: user.username ? `@${user.username}` : user.name || 'X account',
    avatar: user.profile_image_url || null,
    accessToken: token.access_token,
    refreshToken: token.refresh_token || null,
    tokenExpiresAt: Date.now() + (token.expires_in || 7200) * 1000,
    meta: { username: user.username || null },
  });
}

async function handleCallback(platform, code, state, base) {
  if (!verifyState(state, platform)) {
    throw new Error('OAuth state check failed - start the connection again from ClipForge.');
  }
  if (!code) throw new Error('Authorization was cancelled.');

  if (platform === 'youtube') return exchangeGoogle(code, base);
  if (platform === 'facebook' || platform === 'instagram') return exchangeMeta(code, base, platform);
  if (platform === 'tiktok') return exchangeTikTok(code, base);
  if (platform === 'x') return exchangeX(code, state, base);
  throw new Error(`Unsupported platform: ${platform}`);
}

module.exports = { authUrl, handleCallback, callbackUrl, SCOPES };
