'use strict';

const fs = require('node:fs');
const { mapPrivacy, buildCaption, errorText } = require('./util');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_URL =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';

function credentials(settings) {
  const c = settings?.platforms?.youtube || {};
  return { clientId: c.clientId || '', clientSecret: c.clientSecret || '' };
}

function isConfigured(settings) {
  const { clientId, clientSecret } = credentials(settings);
  return Boolean(clientId && clientSecret);
}

async function refreshToken(account, settings) {
  const { clientId, clientSecret } = credentials(settings);
  if (!account.refreshToken) throw new Error('YouTube session expired. Reconnect the channel.');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: account.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.error || 'YouTube token refresh failed');
  account.accessToken = data.access_token;
  account.tokenExpiresAt = Date.now() + (data.expires_in || 3600) * 1000;
  return account.accessToken;
}

async function accessToken(account, settings) {
  if (account.accessToken && account.tokenExpiresAt && Date.now() < account.tokenExpiresAt - 60_000) {
    return account.accessToken;
  }
  return refreshToken(account, settings);
}

async function publish({ account, post, mediaPath, settings }) {
  const token = await accessToken(account, settings);
  const size = fs.statSync(mediaPath).size;

  const title = (post.title || post.caption || 'Untitled video').trim().slice(0, 100);
  let description = buildCaption(post, 4900);
  if (post.shorts && !/#shorts/i.test(`${title} ${description}`)) {
    description = `${description}\n\n#Shorts`.trim();
  }

  const initRes = await fetch(UPLOAD_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json; charset=UTF-8',
      'x-upload-content-length': String(size),
      'x-upload-content-type': 'video/*',
    },
    body: JSON.stringify({
      snippet: { title, description, categoryId: '22' },
      status: { privacyStatus: mapPrivacy(post.privacy), selfDeclaredMadeForKids: false },
    }),
  });

  if (!initRes.ok) throw new Error(`YouTube rejected the upload: ${await errorText(initRes)}`);

  const location = initRes.headers.get('location');
  if (!location) throw new Error('YouTube did not return an upload URL.');

  const upload = await fetch(location, {
    method: 'PUT',
    headers: { 'content-type': 'video/*', 'content-length': String(size) },
    body: fs.createReadStream(mediaPath),
    duplex: 'half',
  });

  const data = await upload.json().catch(() => ({}));
  if (!upload.ok) throw new Error(`YouTube upload failed: ${data?.error?.message || upload.status}`);

  return { publishId: data.id, url: data.id ? `https://youtu.be/${data.id}` : null };
}

module.exports = { key: 'youtube', label: 'YouTube', isConfigured, publish, refreshToken };
