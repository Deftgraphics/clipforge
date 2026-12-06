'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildCaption, fetchJson, sleep } = require('./util');

const API = 'https://api.x.com/2';
const CHUNK = 4 * 1024 * 1024;

function credentials(settings) {
  const c = settings?.platforms?.x || {};
  return { clientId: c.clientId || '', clientSecret: c.clientSecret || '' };
}

function isConfigured(settings) {
  return Boolean(credentials(settings).clientId);
}

async function refreshToken(account, settings) {
  const { clientId, clientSecret } = credentials(settings);
  if (!account.refreshToken) throw new Error('X session expired. Reconnect the account.');
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  if (clientSecret) headers.authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
  const res = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers,
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: account.refreshToken,
      client_id: clientId,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.error || 'X token refresh failed');
  account.accessToken = data.access_token;
  account.refreshToken = data.refresh_token || account.refreshToken;
  account.tokenExpiresAt = Date.now() + (data.expires_in || 7200) * 1000;
  return account.accessToken;
}

async function accessToken(account, settings) {
  if (account.accessToken && account.tokenExpiresAt && Date.now() < account.tokenExpiresAt - 60_000) {
    return account.accessToken;
  }
  return refreshToken(account, settings);
}

async function initUpload(token, size) {
  const data = await fetchJson(`${API}/media/upload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      command: 'INIT',
      total_bytes: size,
      media_type: 'video/mp4',
      media_category: 'tweet_video',
    }),
  });
  return data?.data?.id || data?.data?.media_id_string || data?.media_id_string;
}

async function appendChunk(token, mediaId, filePath, index, start, end) {
  const form = new FormData();
  form.append('segment_index', String(index));
  const blob = await fs.openAsBlob(filePath, { type: 'video/mp4' });
  const chunk = blob.slice(start, end + 1, 'video/mp4');
  form.append('media', chunk, `${path.basename(filePath)}.part${index}`);
  const res = await fetch(`${API}/media/upload/${mediaId}/append`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`X chunk ${index + 1} failed (${res.status}): ${text.slice(0, 200)}`);
  }
}

async function finalize(token, mediaId) {
  await fetch(`${API}/media/upload/${mediaId}/finalize`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
  for (let i = 0; i < 40; i += 1) {
    await sleep(3000);
    const res = await fetch(`${API}/media/upload?command=STATUS&media_id=${encodeURIComponent(mediaId)}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    const info = data?.data?.processing_info || data?.processing_info;
    if (!info) return;
    if (info.state === 'succeeded') return;
    if (info.state === 'failed') throw new Error(`X could not process the video: ${info.error?.message || 'unknown'}`);
  }
  throw new Error('X timed out processing the video.');
}

async function publish({ account, post, mediaPath, settings }) {
  const token = await accessToken(account, settings);
  const size = fs.statSync(mediaPath).size;

  const mediaId = await initUpload(token, size);
  if (!mediaId) throw new Error('X did not return a media id.');

  let index = 0;
  for (let start = 0; start < size; start += CHUNK) {
    const end = Math.min(start + CHUNK, size) - 1;
    await appendChunk(token, mediaId, mediaPath, index, start, end);
    index += 1;
  }
  await finalize(token, mediaId);

  let text = buildCaption(post, 280);
  if (text.length > 280) text = `${text.slice(0, 277)}...`;

  const tweet = await fetchJson(`${API}/tweets`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ text, media: { media_ids: [mediaId] } }),
  });
  const id = tweet?.data?.id;
  if (!id) throw new Error('X did not return a post id.');

  return { publishId: id, url: `https://x.com/i/status/${id}`, note: 'Posted to X.' };
}

module.exports = { key: 'x', label: 'X (Twitter)', isConfigured, publish, refreshToken };
