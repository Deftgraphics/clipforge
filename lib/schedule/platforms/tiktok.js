'use strict';

const fs = require('node:fs');
const { buildCaption, fetchJson } = require('./util');

const API = 'https://open.tiktokapis.com/v2';

function credentials(settings) {
  const c = settings?.platforms?.tiktok || {};
  return { clientKey: c.clientKey || '', clientSecret: c.clientSecret || '' };
}

function isConfigured(settings) {
  const { clientKey, clientSecret } = credentials(settings);
  return Boolean(clientKey && clientSecret);
}

function privacyFor(value) {
  switch (String(value || '').toLowerCase()) {
    case 'private':
      return 'SELF_ONLY';
    case 'friends':
      return 'MUTUAL_FOLLOW_FRIENDS';
    default:
      return 'PUBLIC_TO_EVERYONE';
  }
}

async function refreshToken(account, settings) {
  const { clientKey, clientSecret } = credentials(settings);
  if (!account.refreshToken) throw new Error('TikTok session expired. Reconnect the account.');
  const data = await fetchJson(`${API}/oauth/token/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: account.refreshToken,
    }),
  });
  account.accessToken = data.access_token;
  account.refreshToken = data.refresh_token || account.refreshToken;
  account.tokenExpiresAt = Date.now() + (data.expires_in || 86400) * 1000;
  return account.accessToken;
}

async function accessToken(account, settings) {
  if (account.accessToken && account.tokenExpiresAt && Date.now() < account.tokenExpiresAt - 60_000) {
    return account.accessToken;
  }
  return refreshToken(account, settings);
}

function planChunks(size) {
  const MIN = 5 * 1024 * 1024;
  const MAX = 64 * 1024 * 1024;
  if (size <= MIN) return { chunkSize: size, totalChunks: 1 };
  let chunkSize = 10 * 1024 * 1024;
  if (chunkSize > MAX) chunkSize = MAX;
  let totalChunks = Math.floor(size / chunkSize);
  if (size % chunkSize !== 0) totalChunks += 1;
  if (totalChunks > 1000) {
    chunkSize = Math.ceil(size / 1000);
    totalChunks = Math.ceil(size / chunkSize);
  }
  return { chunkSize, totalChunks };
}

async function publish({ account, post, mediaPath, settings }) {
  const token = await accessToken(account, settings);
  const size = fs.statSync(mediaPath).size;
  if (!size) throw new Error('Video file is empty.');

  const { chunkSize, totalChunks } = planChunks(size);
  const title = buildCaption(post, 2200) || post.title || 'New video';

  const init = await fetchJson(`${API}/post/publish/video/init/`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({
      post_info: {
        title,
        privacy_level: privacyFor(post.privacy),
        disable_duet: Boolean(post.disableDuet),
        disable_comment: Boolean(post.disableComments),
        disable_stitch: Boolean(post.disableStitch),
        video_cover_timestamp_ms: 1000,
      },
      source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunkSize, total_chunk_count: totalChunks },
    }),
  });

  const uploadUrl = init?.data?.upload_url;
  const publishId = init?.data?.publish_id;
  if (!uploadUrl || !publishId) {
    throw new Error(`TikTok did not return an upload URL: ${JSON.stringify(init?.error || init)}`);
  }

  for (let index = 0; index < totalChunks; index += 1) {
    const start = index * chunkSize;
    const end = Math.min(start + chunkSize, size) - 1;
    const res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'video/mp4',
        'content-length': String(end - start + 1),
        'content-range': `bytes ${start}-${end}/${size}`,
      },
      body: fs.createReadStream(mediaPath, { start, end }),
      duplex: 'half',
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`TikTok chunk ${index + 1}/${totalChunks} failed (${res.status}): ${detail.slice(0, 200)}`);
    }
  }

  return {
    publishId,
    url: null,
    note: 'TikTok processes uploads asynchronously - check the TikTok app in a few minutes.',
  };
}

async function status(account, publishId, settings) {
  const token = await accessToken(account, settings);
  return fetchJson(`${API}/post/publish/status/fetch/`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ publish_id: publishId }),
  });
}

module.exports = { key: 'tiktok', label: 'TikTok', isConfigured, publish, refreshToken, status };
